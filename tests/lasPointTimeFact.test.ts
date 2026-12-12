/**
 * A LAS or COPC source whose records carry GPS time names that time as a loss
 * before an output without a GPS time field drops it. A file whose time is
 * absent, all 0 or all marked invalid does not.
 */
import { describe, expect, it } from 'vitest';
import { loadLas } from '../src/io/loadLas';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN, spectralLosses } from '../src/convert/spectralLoss';
import { streamedSpectral } from '../src/io/sourceSpectral';
import { toXyz } from '../src/io/exporters';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';

const N = 3;
const TIMES = [300000000.125, 300000000.5, 300000001.75];

function cloud(opts: { gps?: number[]; colours?: boolean; invalid?: boolean }): PointCloud {
  return new PointCloud({
    positions: new Float32Array([0, 0, 0, 1, 1, 1, 2, 2, 2]),
    intensity: new Uint16Array([10, 20, 30]),
    ...(opts.gps ? { gpsTime: new Float64Array(opts.gps) } : {}),
    ...(opts.colours ? { colors: new Uint8Array(N * 3).fill(128) } : {}),
    ...(opts.invalid ? { attributeInvalid: new Uint8Array(N).fill(ATTR_TIME_INVALID) } : {}),
    origin: [500000, 4000000, 100],
    sourceFormat: 'xyz',
    name: 'timed',
  });
}

/** The cloud written as LAS and opened again with the app's reader. */
async function reopened(pc: PointCloud, format: 'las' | 'las14'): Promise<{ back: PointCloud; bytes: Uint8Array }> {
  const { file, report } = convertCloud(pc, { format });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  const bytes = file!.bytes;
  return { back: await loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'timed.las'), bytes };
}

/** GPS time of each record, from the LAS bytes. */
function gpsOf(bytes: Uint8Array): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const format = bytes[104];
  const recLen = dv.getUint16(105, true);
  const n = format >= 6 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  const at = format >= 6 ? 22 : 20;
  return Array.from({ length: n }, (_, i) => dv.getFloat64(offset + i * recLen + at, true));
}

describe('a reopened LAS with GPS time', () => {
  for (const format of ['las14', 'las'] as const) {
    it(`(${format}) records the time as a source fact`, async () => {
      const { back } = await reopened(cloud({ gps: TIMES }), format);
      expect(back.metadata?.spectral?.pointTime).toBe(true);
    });
  }

  it('ASC is refused without the tick and the reduced copy names the GPS time', async () => {
    const { back } = await reopened(cloud({ gps: TIMES }), 'las14');
    const refused = convertCloud(back, { format: 'asc' });
    expect(refused.file).toBeNull();
    const why = JSON.stringify(refused.report.log);
    expect(why).toMatch(/per-point GPS time is not written/i);
    expect(why).toContain(SPECTRAL_LOSS_OPT_IN);
    const reduced = convertCloud(back, { format: 'asc', allowSpectralLoss: true });
    expect(reduced.report.ok).toBe(true);
    expect(new TextDecoder().decode(reduced.file!.bytes)).toMatch(/per-point GPS time is not written/i);
  });

  it('CSV is gated in the export panel, and XYZ writes the loss in its header', async () => {
    const { back } = await reopened(cloud({ gps: TIMES }), 'las14');
    for (const target of ['csv', 'xyz', 'ply', 'obj'] as const) {
      expect(spectralLosses(exportClassFacts(back).spectral, {}, target).join(' '), target).toMatch(/per-point GPS time is not written/i);
    }
    expect(toXyz(back)).toMatch(/per-point GPS time is not written/i);
  });

  it('LAS to LAS keeps the times without a prompt', async () => {
    const { back } = await reopened(cloud({ gps: TIMES }), 'las14');
    for (const format of ['las14', 'las'] as const) {
      const { file, report } = convertCloud(back, { format });
      expect(report.ok, format).toBe(true);
      expect(JSON.stringify(report.log), format).not.toContain('Reduced copy');
      expect(gpsOf(file!.bytes), format).toEqual(TIMES);
    }
  });
});

describe('a reopened LAS without usable GPS time', () => {
  it('format 0 (no GPS time field) does not prompt', async () => {
    const { back, bytes } = await reopened(cloud({}), 'las');
    expect(bytes[104]).toBe(0);
    expect(back.metadata?.spectral?.pointTime).toBeUndefined();
    expect(convertCloud(back, { format: 'asc' }).report.ok).toBe(true);
  });

  it('format 2 (colour, no GPS time field) does not prompt', async () => {
    const { back, bytes } = await reopened(cloud({ colours: true }), 'las');
    expect(bytes[104]).toBe(2);
    expect(back.metadata?.spectral?.pointTime).toBeUndefined();
    expect(spectralLosses(exportClassFacts(back).spectral, {}, 'csv')).toEqual([]);
  });

  it('format 1 with every time 0 does not prompt', async () => {
    const { back, bytes } = await reopened(cloud({ gps: [0, 0, 0] }), 'las');
    expect(bytes[104]).toBe(1);
    expect(back.gpsTime).toBeDefined();
    expect(back.metadata?.spectral?.pointTime).toBeUndefined();
    expect(convertCloud(back, { format: 'asc' }).report.ok).toBe(true);
    expect(spectralLosses(exportClassFacts(back).spectral, {}, 'csv')).toEqual([]);
  });

  it('LAS 1.4 with every time marked invalid does not prompt', async () => {
    const { back } = await reopened(cloud({ gps: [5, 6, 7], invalid: true }), 'las14');
    expect(Array.from(back.attributeInvalid!)).toEqual([ATTR_TIME_INVALID, ATTR_TIME_INVALID, ATTR_TIME_INVALID]);
    expect(back.metadata?.spectral?.pointTime).toBeUndefined();
    // The gps_time_valid field itself is an Extra Bytes loss; the time is not.
    expect(spectralLosses(exportClassFacts(back).spectral, {}, 'csv').join(' ')).not.toMatch(/GPS time/);
  });
});

describe('a streamed COPC source', () => {
  const copc = (gpsTimeRange: [number, number]) => ({
    kind: 'copc',
    metadata: { header: { pointDataRecordFormat: 6 }, info: { gpsTimeRange } },
  });

  it('names the GPS time when its info record gives a time range other than 0', () => {
    expect(streamedSpectral(copc([300000000, 300000100]))?.pointTime).toBe(true);
    expect(spectralLosses(streamedSpectral(copc([300000000, 300000100])), {}, 'csv').join(' ')).toMatch(/per-point GPS time/);
  });

  it('does not when the range is 0 to 0 or not finite', () => {
    expect(streamedSpectral(copc([0, 0]))).toBeUndefined();
    expect(streamedSpectral(copc([NaN, NaN]))).toBeUndefined();
  });
});
