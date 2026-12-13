/**
 * A producer's `gps_time_valid` flag field states which points hold a
 * measured GPS time. A point it marks measured holds that time even where the
 * stored value is 0, so an output without a GPS time field names the loss.
 * A file with no such field, or with every point marked invalid, is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { spectralLosses } from '../src/convert/spectralLoss';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';

const TIME_LOSS = /per-point GPS time is not written/i;

/** A LAS 1.4 file with GPS time `gps` and, when `invalid` is given, a gps_time_valid field. */
function producerLas(gps: number[], invalid?: number[]): Uint8Array {
  const pc = new PointCloud({
    positions: new Float32Array(gps.flatMap((_, i) => [i, i, i])),
    intensity: new Uint16Array(gps.map((_, i) => 10 * (i + 1))),
    gpsTime: new Float64Array(gps),
    ...(invalid ? { attributeInvalid: new Uint8Array(invalid.map((b) => (b ? ATTR_TIME_INVALID : 0))) } : {}),
    origin: [500000, 4000000, 100],
    sourceFormat: 'xyz',
    name: 'timed',
  });
  const { file, report } = convertCloud(pc, { format: 'las14' });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const bytes = file!.bytes.slice();
  // Another producer's file: its System Identifier is not this viewer's.
  const id = new TextEncoder().encode('Producer');
  bytes.fill(0, 26, 58);
  bytes.set(id, 26);
  return bytes;
}

const open = (bytes: Uint8Array): Promise<PointCloud> => loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'producer.las');
const csvLosses = (pc: PointCloud): string => spectralLosses(exportClassFacts(pc).spectral, {}, 'csv').join(' ');

describe('a producer LAS whose gps_time_valid flags mark a zero time measured', () => {
  it('names the time as a loss before CSV drops it', async () => {
    const pc = await open(producerLas([0, 0, 0], [0, 1, 0]));
    expect(Array.from(pc.attributeInvalid!)).toEqual([0, ATTR_TIME_INVALID, 0]);
    expect(pc.metadata?.spectral?.pointTime).toBe(true);
    expect(csvLosses(pc)).toMatch(TIME_LOSS);
  });

  it('LAS to LAS keeps the values and the flags', async () => {
    const pc = await open(producerLas([0, 0, 0], [0, 1, 0]));
    // The source field is rewritten from the flags, so its own bytes are the only loss.
    const { file, report } = convertCloud(pc, { format: 'las14', allowSpectralLoss: true });
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'again.las');
    expect(Array.from(back.gpsTime!)).toEqual([0, 0, 0]);
    expect(Array.from(back.attributeInvalid!)).toEqual([0, ATTR_TIME_INVALID, 0]);
    expect(back.metadata?.spectral?.pointTime).toBe(true);
  });

  it('a time of 1 behaves the same way', async () => {
    const pc = await open(producerLas([0, 0, 1], [0, 1, 0]));
    expect(csvLosses(pc)).toMatch(TIME_LOSS);
  });
});

describe('controls', () => {
  it('a zero-filled time with no validity field is not a measured time', async () => {
    const pc = await open(producerLas([0, 0, 0]));
    expect(pc.metadata?.spectral?.pointTime).toBeUndefined();
    expect(csvLosses(pc)).not.toMatch(TIME_LOSS);
  });

  it('a zero time with every point flagged invalid is not a measured time', async () => {
    const pc = await open(producerLas([0, 0, 0], [1, 1, 1]));
    expect(pc.metadata?.spectral?.pointTime).toBeUndefined();
    expect(csvLosses(pc)).not.toMatch(TIME_LOSS);
  });
});
