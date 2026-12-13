/**
 * E57 point time decided per scan. A scan that declares its acquisitionStart
 * gets absolute adjusted standard GPS time; a scan that does not keeps its
 * offsets in `time_offset_s` with GPS time marked invalid. Every point keeps
 * its scan number as point source ID, so offsets of one scan stay together.
 * The LAS bytes are read directly here, not through the app's reader.
 */
import { describe, expect, it } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN, spectralLosses } from '../src/convert/spectralLoss';
import { toXyz } from '../src/io/exporters';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { ATTR_TIME_INVALID, type PointCloud } from '../src/model/PointCloud';
import { buildE57, type E57ScanSpec } from './helpers/e57Writer';

const cstr = (b: Uint8Array): string => new TextDecoder().decode(b).replace(/\0.*$/s, '');
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

const START_A = 1_300_000_000;
const A_STAMPS = [0.125, 0.5];
const B_STAMPS = [0.25, 2];

function station(name: string, stamps: number[], x0: number, start?: number): E57ScanSpec {
  return {
    name,
    fields: [
      { name: 'cartesianX', type: 'float', values: stamps.map((_, i) => x0 + i) },
      { name: 'cartesianY', type: 'float', values: stamps.map((_, i) => 10 + i) },
      { name: 'cartesianZ', type: 'float', values: stamps.map(() => 5) },
      { name: 'timeStamp', type: 'float', precision: 'double', values: stamps },
    ],
    ...(start !== undefined ? { acquisitionStart: start } : {}),
  };
}

const A = (start?: number): E57ScanSpec => station('a', A_STAMPS, 0, start);
const B = (start?: number): E57ScanSpec => station('b', B_STAMPS, 100, start);
const load = (scans: E57ScanSpec[]): Promise<PointCloud> => loadE57(buildE57({ scans }), 'stations.e57');

interface LasRead {
  minor: number;
  format: number;
  globalEncoding: number;
  gps: number[];
  psid: number[];
  fields: Map<string, number[]>;
}

/** GPS time, point source ID and Extra Bytes fields of a LAS file, from its bytes. */
function readLas(bytes: Uint8Array): LasRead {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minor = bytes[25];
  const headerSize = dv.getUint16(94, true);
  const offset = dv.getUint32(96, true);
  const vlrs = dv.getUint32(100, true);
  const format = bytes[104];
  const recLen = dv.getUint16(105, true);
  const n = format >= 6 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  const gpsAt = ({ 1: 20, 3: 20, 6: 22, 7: 22, 8: 22 } as Record<number, number>)[format];
  const psidAt = format >= 6 ? 20 : 18;
  const coreLen = ({ 0: 20, 1: 28, 2: 26, 3: 34, 6: 30, 7: 36, 8: 38 } as Record<number, number>)[format]!;
  const at = (i: number): number => offset + i * recLen;
  const gps = Array.from({ length: n }, (_, i) => (gpsAt === undefined ? NaN : dv.getFloat64(at(i) + gpsAt, true)));
  const psid = Array.from({ length: n }, (_, i) => dv.getUint16(at(i) + psidAt, true));
  const fields = new Map<string, number[]>();
  let p = headerSize;
  for (let v = 0; v < vlrs; v++) {
    const size = dv.getUint16(p + 20, true);
    if (cstr(bytes.subarray(p + 2, p + 18)) === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) {
      let col = coreLen;
      for (let d = 0; d < size / 192; d++) {
        const o = p + 54 + d * 192;
        const type = bytes[o + 2];
        const c = col;
        fields.set(cstr(bytes.subarray(o + 4, o + 36)), Array.from({ length: n }, (_, i) =>
          type === 1 ? dv.getUint8(at(i) + c) : type === 10 ? dv.getFloat64(at(i) + c, true) : NaN));
        col += [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8][type]!;
      }
    }
    p += 54 + size;
  }
  return { minor, format, globalEncoding: dv.getUint16(6, true), gps, psid, fields };
}

const las14 = (pc: PointCloud): LasRead => {
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return readLas(file!.bytes);
};

const gpsOf = (start: number, stamps: number[]): number[] => stamps.map((t) => start - 1e9 + t);

describe('E57 stations, both with acquisitionStart', () => {
  it('writes absolute GPS time for every point, no offsets field, bit 0 set', async () => {
    const START_B = START_A + 3600;
    const las = las14(await load([A(START_A), B(START_B)]));
    expect(las.gps).toEqual([...gpsOf(START_A, A_STAMPS), ...gpsOf(START_B, B_STAMPS)]);
    expect(las.globalEncoding & 1).toBe(1);
    expect(las.fields.has('time_offset_s')).toBe(false);
    expect(las.fields.has('gps_time_valid')).toBe(false);
  });
});

describe('E57 stations, only one with acquisitionStart', () => {
  it('A with a start, B without: A keeps its GPS time, B keeps its offsets marked invalid', async () => {
    const pc = await load([A(START_A), B()]);
    expect(Array.from(pc.gpsTime!)).toEqual([300000000.125, 300000000.5, 0, 0]);
    expect(Array.from(pc.attributeInvalid!)).toEqual([0, 0, ATTR_TIME_INVALID, ATTR_TIME_INVALID]);
    expect(Array.from(pc.pointSourceId!)).toEqual([1, 1, 2, 2]);
    expect(pc.metadata?.gpsTimeType).toBe('adjusted-standard');
    const las = las14(pc);
    expect(las.minor).toBe(4);
    expect(las.gps).toEqual([300000000.125, 300000000.5, 0, 0]);
    expect(las.globalEncoding & 1).toBe(1);
    expect(las.fields.get('gps_time_valid')).toEqual([1, 1, 0, 0]);
    expect(las.fields.get('time_offset_s')).toEqual([...A_STAMPS, ...B_STAMPS]);
    expect(las.psid).toEqual([1, 1, 2, 2]);
  });

  it('B with a start, A without', async () => {
    const START_B = START_A + 10;
    const las = las14(await load([A(), B(START_B)]));
    expect(las.gps).toEqual([0, 0, ...gpsOf(START_B, B_STAMPS)]);
    expect(las.fields.get('gps_time_valid')).toEqual([0, 0, 1, 1]);
    expect(las.fields.get('time_offset_s')).toEqual([...A_STAMPS, ...B_STAMPS]);
    expect(las.psid).toEqual([1, 1, 2, 2]);
  });

  it('the same stations in reverse order keep their own times', async () => {
    const las = las14(await load([B(), A(START_A)]));
    expect(las.gps).toEqual([0, 0, 300000000.125, 300000000.5]);
    expect(las.fields.get('gps_time_valid')).toEqual([0, 0, 1, 1]);
    expect(las.fields.get('time_offset_s')).toEqual([...B_STAMPS, ...A_STAMPS]);
    expect(las.psid).toEqual([1, 1, 2, 2]);
    expect(las.globalEncoding & 1).toBe(1);
  });

  it('reopening the LAS 1.4 reads the times, the invalid marks and the station numbers back', async () => {
    const { file } = convertCloud(await load([A(START_A), B()]), { format: 'las14' });
    const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'stations.las');
    expect(Array.from(back.gpsTime!)).toEqual([300000000.125, 300000000.5, 0, 0]);
    expect(Array.from(back.attributeInvalid!)).toEqual([0, 0, ATTR_TIME_INVALID, ATTR_TIME_INVALID]);
    expect(Array.from(back.pointSourceId!)).toEqual([1, 1, 2, 2]);
  });

  it('LAS 1.2, ASC and CSV need the reduced-copy tick and name what is lost', async () => {
    const pc = await load([A(START_A), B()]);
    for (const format of ['las', 'asc'] as const) {
      const refused = convertCloud(pc, { format });
      expect(refused.file, format).toBeNull();
      const why = JSON.stringify(refused.report.log);
      expect(why, format).toContain('time_offset_s');
      expect(why, format).toContain(SPECTRAL_LOSS_OPT_IN);
      const reduced = convertCloud(pc, { format, allowSpectralLoss: true });
      expect(reduced.report.ok, format).toBe(true);
      expect(text(reduced.file!.bytes), format).toContain('time_offset_s');
    }
    expect(JSON.stringify(convertCloud(pc, { format: 'las' }).report.log)).toContain('2 points with no valid GPS time');
    expect(JSON.stringify(convertCloud(pc, { format: 'asc' }).report.log)).toMatch(/per-point GPS time is not written/i);
    // CSV has no comment line, so the panel gate is where it is named; XYZ also writes it.
    const csvLoss = spectralLosses(exportClassFacts(pc).spectral, {}, 'csv').join(' ');
    expect(csvLoss).toMatch(/per-point GPS time is not written/i);
    expect(csvLoss).toContain('time_offset_s');
    expect(toXyz(pc)).toContain('time_offset_s');
    // LAS 1.2 still writes the absolute times and the station numbers.
    const reduced = readLas(convertCloud(pc, { format: 'las', allowSpectralLoss: true }).file!.bytes);
    expect(reduced.gps).toEqual([300000000.125, 300000000.5, 0, 0]);
    expect(reduced.psid).toEqual([1, 1, 2, 2]);
  });
});

describe('E57 stations, none with acquisitionStart', () => {
  it('keeps offsets only, writes GPS time 0 and does not declare adjusted standard GPS time', async () => {
    const pc = await load([A(), B()]);
    expect(pc.gpsTime).toBeUndefined();
    expect(pc.metadata?.gpsTimeType).toBeUndefined();
    const las = las14(pc);
    expect(las.gps).toEqual([0, 0, 0, 0]);
    expect(las.globalEncoding & 1).toBe(0);
    expect(las.fields.get('time_offset_s')).toEqual([...A_STAMPS, ...B_STAMPS]);
    expect(las.fields.has('gps_time_valid')).toBe(false);
    expect(las.psid).toEqual([1, 1, 2, 2]);
  });

  it('LAS 1.2 and ASC need the reduced-copy tick', async () => {
    const pc = await load([A(), B()]);
    for (const format of ['las', 'asc'] as const) {
      expect(convertCloud(pc, { format }).file, format).toBeNull();
      expect(convertCloud(pc, { format, allowSpectralLoss: true }).report.ok, format).toBe(true);
    }
  });
});
